import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { appRoot } from "@/lib/app-root";

const PREAMBLE = path.join(appRoot(), "examples/minimal-thesis/thesis/preamble");

export const pdflatex = (() => {
  try { execFileSync("pdflatex", ["--version"], { stdio: "ignore" }); return true; }
  catch { return false; }
})();
export const requirePdflatex = process.env.REQUIRE_PDFLATEX === "1";
export const pdflatexMissing = "REQUIRE_PDFLATEX is 1 but pdflatex is not on PATH";
export const BUILD_FORMATS = [["lmodern", ""], ["newtx", "\\def\\SerifFormat{}\n"]] as const;

export function writeDocument(dir: string, name: string, head: string, body: string): void {
  fs.writeFileSync(path.join(dir, `${name}.tex`), `${head}\\documentclass[12pt,a4paper,oneside]{report}\n\\input{${PREAMBLE}}\n\\begin{document}\n${body}\n\\end{document}\n`);
}

/** Runs one pdfLaTeX pass and returns its log, which holds any errors. */
export function runPdflatex(dir: string, name: string): string {
  try {
    execFileSync("pdflatex", ["-interaction=nonstopmode", "-no-shell-escape", `${name}.tex`], { cwd: dir, stdio: "pipe" });
  } catch {
    // pdfLaTeX exits non-zero on errors, which the caller reads from the log.
  }
  return fs.readFileSync(path.join(dir, `${name}.log`), "utf8");
}
