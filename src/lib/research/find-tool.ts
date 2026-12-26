import fs from "node:fs/promises";
import path from "node:path";
import { MAX_OUTPUT_CHARS, truncate } from "@/lib/text-limit";
import { normaliseDoi, parseLibrary } from "@/lib/bibliography/library";
import { researchHttp, type ResearchHttp } from "./http";
import type { FindInput } from "./search-input";
import { findSources, formatFind } from "./search";

const UNREADABLE_LIBRARY = "The bibliography cannot be read; fix it before searching.";

export async function runFindSources(options: { root: string; signal: AbortSignal; http?: ResearchHttp }, input: FindInput): Promise<{ text: string; ok: boolean }> {
  try {
    const http = options.http ?? researchHttp({ signal: options.signal });
    const result = await findSources(input, http, async () => {
      const text = await fs.readFile(path.join(options.root, "references/library.bib"), "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return "";
        throw new Error(UNREADABLE_LIBRARY);
      });
      const library = parseLibrary(text);
      if (library.problems.some((problem) => problem.kind === "unreadableLibrary")) throw new Error(UNREADABLE_LIBRARY);
      return new Map(library.entries.flatMap((entry) => {
        const doi = normaliseDoi(entry.fields.doi ?? "");
        return doi ? [[doi, entry.key] as const] : [];
      }));
    });
    return { text: formatFind(result), ok: result.unavailable.length !== 3 };
  } catch (error) {
    return { text: truncate(`Search refused: ${error instanceof Error ? error.message : "search failed"}`, MAX_OUTPUT_CHARS), ok: false };
  }
}
