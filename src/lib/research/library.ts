import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { writeTarget } from "@/lib/write-target";
import { lockHolds, serializeWrites } from "@/lib/lock";
import { importEntry, type ScriptRunner } from "@/lib/bibliography/import";
import type { CiteKey } from "@/lib/bibliography/types";
import { entryFirstAuthor, parseLibrary } from "@/lib/bibliography/library";
import { latexToText } from "@/lib/thesis/latex";
import type { Storage } from "@/lib/workspace";
import type { SourceRef } from "./refs";
import { expectationError, normalisedWords, type SourceExpectation } from "./tools";

export type LibraryAdd = { status: "added" | "present"; key: CiteKey; warnings?: string[] } | { status: "refused"; message: string };

function authorMatches(expected: string, actual: string): boolean {
  const want = normalisedWords(expected);
  const have = normalisedWords(actual);
  if (!want.length || want.length > 6 || !have.length) return false;
  const endsWith = (words: string[]) => want.length >= words.length && words.every((word, index) => word === want[want.length - words.length + index]);
  if (endsWith(have)) return true;
  const whole = (words: string[]) => want.length === words.length && endsWith(words);
  const acronym = /(?:^|[\s:(])([A-Z]{2,})\)?$/.exec(actual)?.[1];
  if (!acronym) return false;
  return (want.length === 1 && want[0] === normalisedWords(acronym)[0]) ||
    whole(normalisedWords(actual.slice(0, actual.lastIndexOf(acronym))));
}

export function addToLibrary(options: {
  root: string; storage?: Storage; runId: string; signal: AbortSignal; ref: SourceRef; expect: SourceExpectation; scripts: ScriptRunner; onWrite(rel: string): void;
}): Promise<LibraryAdd> {
  return serializeWrites(options.storage ?? options.root, async () => {
    const { root, runId, signal, ref, scripts, onWrite } = options;
    const invalid = expectationError(options.expect);
    if (invalid) return { status: "refused", message: invalid };
    const rel = "references/library.bib";
    const check = writeTarget(root, rel);
    if ("error" in check) return { status: "refused", message: check.error };
    if (signal.aborted || !await lockHolds(options.storage ?? root, runId)) return { status: "refused", message: "The agent run is no longer working." };
    const file = path.join(root, rel);
    const text = await fs.readFile(file, "utf8");
    const result = await importEntry(options.storage ?? root, text, ref, scripts);
    if ("refused" in result) return { status: "refused", message: result.refused };
    const entry = parseLibrary(result.next).entries.find((entry) => entry.key === result.key)!;
    const title = latexToText(entry.fields.title ?? "");
    const author = entryFirstAuthor(entry.fields);
    const titleWords = new Set(normalisedWords(title));
    if (!normalisedWords(options.expect.title).filter((word) => word.length >= 4).every((word) => titleWords.has(word)) ||
      (options.expect.author !== undefined && !authorMatches(options.expect.author, author))) {
      return { status: "refused", message: `The record does not match the expectation. The record is “${title || "Untitled"}”, first author: ${author || "not given"}, year: ${entry.fields.year || entry.fields.date?.slice(0, 4) || "not given"}. Check the source reference and try again.` };
    }
    if (result.next === text) return { status: "present", key: result.key };
    const recheck = writeTarget(root, rel);
    if ("error" in recheck) return { status: "refused", message: recheck.error };
    if (signal.aborted || !await lockHolds(options.storage ?? root, runId)) return { status: "refused", message: "The agent run is no longer working." };
    if (await fs.readFile(file, "utf8") !== text) return { status: "refused", message: "The library changed during the lookup. Try again." };
    const temp = path.join(root, "references", `.${randomUUID()}.bib`);
    try {
      await fs.writeFile(temp, result.next, { flag: "wx" });
      if (!await lockHolds(options.storage ?? root, runId) || signal.aborted) return { status: "refused", message: "The agent run is no longer working." };
      await fs.rename(temp, file);
    } finally {
      await fs.rm(temp, { force: true });
    }
    onWrite(rel);
    return result.warnings ? { status: "added", key: result.key, warnings: result.warnings } : { status: "added", key: result.key };
  });
}
