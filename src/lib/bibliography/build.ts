import fs from "node:fs/promises";
import path from "node:path";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import { readOutputFile } from "../latex/output-file.ts";
import type { BuildCitations, SourcePath } from "@/lib/latex/types";

export function readNumbers(bbl: string, aux: string): Record<string, number> {
  const numbers: Record<string, number> = {};
  for (const match of aux.matchAll(/^\\abx@aux@number\{\d+\}\{([^}]*)\}\{0\}\{[^}]*\}\{(\d+)\}/gm)) {
    if (!Object.hasOwn(numbers, match[1])) Object.defineProperty(numbers, match[1], { value: Number(match[2]), enumerable: true, configurable: true, writable: true });
  }
  if (Object.keys(numbers).length) return numbers;
  const section = /\\refsection\{0\}([\s\S]*?)\\endrefsection/.exec(bbl)?.[1] ?? "";
  const list = /\\datalist(?:\[[^\]]*\])?\{[^}]*\}([\s\S]*?)\\enddatalist/.exec(section)?.[1] ?? "";
  let number = 0;
  for (const entry of list.matchAll(/\\entry\{([^}]*)\}[^\n]*\n([\s\S]*?)\\endentry/g)) {
    if (/\\field\{shorthand\}/.test(entry[2])) continue;
    if (!Object.hasOwn(numbers, entry[1])) Object.defineProperty(numbers, entry[1], { value: ++number, enumerable: true, configurable: true, writable: true });
  }
  return numbers;
}

export function readInputs(synctex: string, realRoot: string, editable: Set<string>): SourcePath[] {
  const sources = new Set<SourcePath>();
  for (const match of synctex.matchAll(/^Input:\d+:(.+)\r?$/gm)) {
    const absolute = path.isAbsolute(match[1]) ? match[1] : path.resolve(realRoot, "thesis", match[1]);
    const relative = path.relative(realRoot, absolute).split(path.sep).join("/");
    if (editable.has(relative)) sources.add(relative as SourcePath);
  }
  return [...sources].sort();
}

export async function readCitations(out: string, root: string, editable: Set<string>): Promise<BuildCitations | null> {
  const optional = async (file: string) => readOutputFile(out, file).then((bytes) => bytes.toString("utf8")).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  try {
    const [bbl, aux, bytes, realRoot] = await Promise.all([optional("main.bbl"), optional("main.aux"), readOutputFile(out, "main.synctex.gz"), fs.realpath(root)]);
    const synctex = (await promisify(gunzip)(bytes)).toString("utf8");
    return { numbers: readNumbers(bbl, aux), inputs: readInputs(synctex, realRoot, editable) };
  } catch { return null; }
}
