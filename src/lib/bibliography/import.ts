import { asStorage, type StorageInput } from "../workspace/index.ts";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { webHosts } from "@/lib/net/host-policy";
import { resolveReadPaperFile } from "@/lib/research/read-paper-path";
import { refText, type SourceRef } from "@/lib/research/refs";
import { normaliseDoi, parseLibrary } from "./library";
import type { CiteKey } from "./types";

export interface ScriptRunner {
  run(script: string, args: string[]): Promise<{ stdout: string; stderr?: string }>;
}

const FONT_WARNING = /^bib\.py: warning: (the thesis fonts cannot set (?:U\+[0-9A-F]{4,6}(?:, )?)+(?: and \d+ more)? in the [a-z]+ field, so make pdf will stop until the author changes the font setup or the entry)$/;

// Only the exact lines bib.py writes for characters the thesis fonts cannot set reach the agent, so no record text can pass through stderr.
export function fontWarnings(stderr: string | undefined): string[] {
  return (stderr ?? "").split("\n").flatMap((line) => FONT_WARNING.exec(line)?.[1] ?? []).slice(0, 8);
}

const exec = promisify(execFile);

export function bibliographyScripts(root: string, hosts?: readonly string[], signal?: AbortSignal): ScriptRunner {
  if (hosts?.length === 0) throw new Error("bibliographyScripts needs at least one host, because an empty READ_PAPER_HOSTS allows none.");
  return {
    // The default list is read per run, so a malformed MANUSCRIPT_WEB_HOSTS refuses that import and not the caller.
    run: async (script, args) => exec("python3", ["-I", script, ...args], {
      cwd: root, timeout: 60_000, maxBuffer: 1024 * 1024, signal,
      env: { ...process.env, READ_PAPER_HOSTS: (hosts ?? webHosts()).join(",") },
    }),
  };
}

/** Why a bib.py lookup failed; `fixed` says the text is a sentence of ours, so it holds none of a server's or an engine's own words. */
export function lookupFailure(error: unknown, page: boolean): { text: string; fixed: boolean } {
  const failure = error as Error & { stderr?: string; code?: string | number; killed?: boolean; signal?: string | null; syscall?: string };
  const source = page ? "The page" : "doi.org";
  const fixed = (text: string) => ({ text, fixed: true });
  const unreachable = fixed(`Could not reach ${page ? "the page" : "doi.org"}. Try again.`);
  if (failure.code === "ENOENT" && failure.syscall?.startsWith("spawn")) return fixed(`Python 3 is not available on this machine, so the ${page ? "page" : "DOI"} cannot be looked up.`);
  if (failure.killed || failure.signal) return fixed(`${source} did not answer within a minute. Try again.`);
  if (failure.stderr === undefined) return { text: failure.message, fixed: false };
  const refusal = /(?:(?:request|redirect|connection) to \S+ refused|(?:(?:final|canonical) )?page link refused)(?::[^>]*)?/i;
  const refused = failure.stderr.trim().split("\n").filter((line) => refusal.test(line)).at(-1)?.match(refusal)?.[0].trim();
  if (refused) {
    return { text: `${refused[0].toUpperCase()}${refused.slice(1).replace(/\.$/, "")}. The author can add a host that is not on the list to MANUSCRIPT_WEB_HOSTS.`, fixed: false };
  }
  if (/HTTP Error 404/.test(failure.stderr)) return fixed(page ? "The page was not found." : "doi.org has no record of this DOI.");
  if (/URLError|HTTP Error 5\d\d|timed out|Name or service not known|nodename nor servname/i.test(failure.stderr)) return unreachable;
  const last = failure.stderr.trim().split("\n").at(-1)?.trim();
  return last ? { text: `${source} lookup failed: ${last}`, fixed: false } : unreachable;
}

export async function importEntry(
  input: StorageInput, libraryText: string, ref: SourceRef, scripts?: ScriptRunner,
): Promise<{ key: CiteKey; next: string; warnings?: string[] } | { refused: string }> {
  const { root, cache } = asStorage(input);
  scripts ??= bibliographyScripts(root);
  const temp = path.join(cache.dir("bibliography/tmp"), `${randomUUID()}.bib`);
  try {
    const parsed = parseLibrary(libraryText);
    const unreadable = parsed.problems.find((problem) => problem.kind === "unreadableLibrary");
    if (unreadable) return { refused: `The library cannot be read from line ${unreadable.line}. Fix that in the LaTeX tab first.` };
    const existing = parsed.entries.find((entry) => ref.kind === "page" ? entry.fields.url === ref.url : normaliseDoi(entry.fields.doi ?? "") === ref.doi);
    if (existing) return { key: existing.key, next: libraryText };
    await cache.ensure("bibliography/tmp");
    await fs.writeFile(temp, libraryText, { flag: "wx" });
    const { stdout, stderr } = await scripts.run(resolveReadPaperFile(root, "scripts/bib.py"), [ref.kind === "page" ? "add-page" : "add", refText(ref), "--bib", temp]);
    const next = await fs.readFile(temp, "utf8");
    const added = parseLibrary(next);
    const key = stdout.trim();
    const entry = added.entries.find((entry) => entry.key === key);
    const newEntries = added.entries.filter((entry) => entry.from >= libraryText.length);
    if (!entry || added.problems.some((problem) => problem.kind === "unreadableLibrary" || problem.kind === "duplicateKey") ||
      !next.startsWith(libraryText) || (next !== libraryText && (newEntries.length !== 1 || newEntries[0] !== entry || !/^[a-z0-9]+$/.test(key)))) {
      return { refused: ref.kind === "page" ? "The page gave no usable BibTeX metadata." : "doi.org gave no usable BibTeX for this DOI." };
    }
    if (next === libraryText) return { key: entry.key, next };
    const identity = ref.kind === "page" ? entry.type === "online" && !!entry.fields.url && !!entry.fields.title : normaliseDoi(entry.fields.doi ?? "") === ref.doi;
    if (!identity) return { refused: ref.kind === "page" ? "The page gave no usable BibTeX metadata." : "doi.org gave no usable BibTeX for this DOI." };
    if (ref.kind === "page") {
      const canonical = new URL(entry.fields.url).href;
      const existing = parsed.entries.find((entry) => {
        try { return new URL(entry.fields.url).href === canonical; } catch { return false; }
      });
      if (existing) return { key: existing.key, next: libraryText };
    }
    const warnings = fontWarnings(stderr);
    return warnings.length ? { key: entry.key, next, warnings } : { key: entry.key, next };
  } catch (error) {
    return { refused: lookupFailure(error, ref.kind === "page").text };
  } finally {
    await fs.rm(temp, { force: true });
  }
}
