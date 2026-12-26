import fs from "node:fs/promises";
import path from "node:path";
import { readOutputFile } from "../latex/output-file.ts";
import type { FloatFacts } from "./types";

export async function readFloats(out: string): Promise<FloatFacts | null> {
  try {
    const root = path.resolve(out);
    const facts: FloatFacts = {};
    const seen = new Set<string>();
    async function read(name: string): Promise<void> {
      if (path.isAbsolute(name) || name.includes("\\") || name.includes("\0")) return;
      const file = path.resolve(root, name);
      const relative = path.relative(root, file);
      if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || seen.has(file)) return;
      let current = root;
      for (const part of relative.split(path.sep)) {
        current = path.join(current, part);
        if ((await fs.lstat(current)).isSymbolicLink()) return;
      }
      seen.add(file);
      const text = (await readOutputFile(root, relative)).toString("utf8");
      for (const match of text.matchAll(/^\\newlabel\{((?:fig|tab):[^}@]+)\}\{\{([^}]*)\}\{([^}]*)\}/gm)) {
        if (match[2]) facts[match[1]] = { number: match[2], page: match[3] };
      }
      for (const match of text.matchAll(/^\\@input\{([^}]+)\}/gm)) await read(match[1]);
    }
    await read("main.aux");
    return facts;
  } catch { return null; }
}
