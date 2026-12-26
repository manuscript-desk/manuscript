import { isStorageArtifact } from "../workspace/names.ts";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { scopedFiles } from "../history";
import type { SourceList, SourcePath, SourceRole } from "./types";

export class SourceError extends Error {
  constructor(readonly status: 400 | 403 | 404, message: string) {
    super(message);
    this.name = "SourceError";
  }
}

function sourceName(file: string): void {
  const parts = file.split("/");
  if (!file || file.includes("\\") || file.includes("\0") || parts.some((p) => !p || p === "." || p === "..")) {
    throw new SourceError(400, "Use a relative source path without dot segments.");
  }
  if (parts.some((p) => p.toLowerCase() === ".git" || p === ".manuscript" || p === "manuscript" || isStorageArtifact(p)) ||
    (parts[0] === "thesis" && parts.slice(1).some((p) => p.startsWith("build"))) ||
    !(file === "references/library.bib" || /^thesis\/.+\.(?:tex|bib)$/.test(file))) {
    throw new SourceError(403, "This file is outside the editable sources.");
  }
}

async function confinePath(root: string, file: string): Promise<SourcePath> {
  sourceName(file);
  const realRoot = await fs.realpath(root);
  let current = realRoot;
  try {
    const parts = file.split("/");
    for (const [index, part] of parts.entries()) {
      current = path.join(current, part);
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) throw new SourceError(403, "Source paths cannot contain symbolic links.");
      if (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) {
        throw new SourceError(403, "The source must be a regular file.");
      }
    }
    const relative = path.relative(realRoot, await fs.realpath(current));
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new SourceError(403, "The source is outside the repository.");
    }
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) {
      throw new SourceError(404, "The source file is gone.");
    }
    throw error;
  }
  return file as SourcePath;
}

async function ignored(root: string, files: string[]): Promise<Set<string>> {
  if (files.length === 0 || !await fs.lstat(path.join(root, ".git")).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  })) return new Set();
  return new Promise((resolve, reject) => {
    const child = execFile("git", ["check-ignore", "--no-index", "--stdin", "-z"], { cwd: root, maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => {
      if (error && error.code !== 1) reject(error);
      else resolve(new Set(stdout.split("\0").filter(Boolean)));
    });
    child.stdin?.end(files.join("\0") + "\0");
  });
}

export async function confineSource(root: string, file: string): Promise<SourcePath> {
  const safe = await confinePath(root, file);
  if ((await ignored(root, [safe])).has(safe)) throw new SourceError(403, "Ignored files are not editable.");
  return safe;
}

export async function sourcePaths(root: string, files?: string[]): Promise<SourcePath[]> {
  const confined: SourcePath[] = [];
  for (const file of files ?? await scopedFiles(root, ["thesis", "references"])) {
    try { sourceName(file); confined.push(file as SourcePath); }
    catch (error) { if (!(error instanceof SourceError)) throw error; }
  }
  const skip = await ignored(root, confined);
  return confined.filter((file) => !skip.has(file));
}

export function inputOrder(source: string): string[] {
  const uncommented = source.replace(/(?<!\\)%[^\n]*/g, "");
  return [...uncommented.matchAll(/\\(?:input|include)\s*\{([^{}]+)\}/g)].map((match) => {
    const name = /\.tex$/.test(match[1]) ? match[1] : `${match[1]}.tex`;
    return path.posix.normalize(path.posix.join("thesis", name));
  });
}

function role(file: string): SourceRole {
  if (file === "thesis/main.tex") return "main";
  if (file === "thesis/preamble.tex") return "preamble";
  if (file === "thesis/metadata.tex") return "metadata";
  if (file.startsWith("thesis/frontmatter/")) return "frontmatter";
  if (file.startsWith("thesis/prose/")) return "chapter";
  if (file === "references/library.bib") return "bibliography";
  return "other";
}

export async function listSources(root: string): Promise<SourceList> {
  const paths = await sourcePaths(root);
  const safe = new Map<string, SourcePath>(paths.map((file) => [file, file]));
  const ordered: SourcePath[] = [];
  const seen = new Set<string>();
  async function visit(file: string): Promise<void> {
    if (seen.has(file) || !safe.has(file)) return;
    seen.add(file);
    ordered.push(safe.get(file)!);
    if (file.endsWith(".tex")) {
      for (const input of inputOrder(await fs.readFile(path.join(root, file), "utf8"))) await visit(input);
    }
  }
  await visit("thesis/main.tex");
  await visit("references/library.bib");
  for (const file of [...safe.keys()].sort()) {
    if (!seen.has(file)) ordered.push(safe.get(file)!);
  }
  return { files: ordered.map((file) => ({ path: file, role: role(file) })) };
}
