import { asStorage, type StorageInput } from "@/lib/workspace";
import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { SourceError } from "./sources";
import { latexWorkspace } from "./workspace";

export const PROJECT_WORDS_REL = "project-words.txt";
export const DICTIONARY_MAX_BATCH = 50;
export const DICTIONARY_MAX_WORD_LENGTH = 64;
export const DICTIONARY_MAX_FILE_BYTES = 512 * 1024;
export const PROJECT_WORD_RE = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;

export const CSPELL_DIRECTIVE_PATTERNS: readonly RegExp[] = [
  /\bc?spell(?:-?checker)?::?/i,
  /\bLocalWords:/,
];

export function findCspellDirective(text: string): string | null {
  for (const pattern of CSPELL_DIRECTIVE_PATTERNS) {
    const match = pattern.exec(text);
    if (match) return match[0];
  }
  return null;
}

export function formatDirectiveRefusal(token: string, existingLine = false): string {
  const where = existingLine
    ? `The affected line contains a cspell directive token (${token}).`
    : `MCP thesis edits may not contain cspell directive tokens (${token}).`;
  return `${where} Remove the directive or use the LaTeX tab instead.`;
}

export const ProjectWordSchema = z.string().min(2).max(DICTIONARY_MAX_WORD_LENGTH)
  .regex(PROJECT_WORD_RE).regex(/[A-Za-z]/)
  .refine((word) => findCspellDirective(word) === null, "Dictionary words must not contain cspell directives.")
  .brand<"ProjectWord">();
export type ProjectWord = z.output<typeof ProjectWordSchema>;

export const AddProjectWordsInputSchema = z.strictObject({
  words: z.array(ProjectWordSchema).min(1).max(DICTIONARY_MAX_BATCH),
});

const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const sizeError = () => new SourceError(400, `${PROJECT_WORDS_REL} exceeds ${DICTIONARY_MAX_FILE_BYTES} bytes.`);

async function readFile(target: string): Promise<{ text: string; stat: Stats | null }> {
  const handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
    if (absent(error)) return null;
    if (error.code === "ELOOP") throw new SourceError(403, `${PROJECT_WORDS_REL} must not be a symbolic link.`);
    throw error;
  });
  if (!handle) return { text: "", stat: null };
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new SourceError(403, `${PROJECT_WORDS_REL} must be a regular file.`);
    if (stat.size > DICTIONARY_MAX_FILE_BYTES) throw sizeError();
    const bytes = Buffer.alloc(DICTIONARY_MAX_FILE_BYTES + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await handle.read(bytes, size, bytes.length - size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > DICTIONARY_MAX_FILE_BYTES) throw sizeError();
    try {
      return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, size)), stat };
    } catch {
      throw new SourceError(400, `${PROJECT_WORDS_REL} must be valid UTF-8.`);
    }
  } finally {
    await handle.close();
  }
}

function snapshot(text: string) {
  const words: ProjectWord[] = [];
  for (const line of text.split(/\r?\n/)) {
    const word = line.trim();
    if (word.length >= 2 && word.length <= DICTIONARY_MAX_WORD_LENGTH && PROJECT_WORD_RE.test(word) && /[A-Za-z]/.test(word)) {
      words.push(word as ProjectWord);
    }
  }
  return { path: PROJECT_WORDS_REL, words, count: words.length, version: createHash("sha256").update(text).digest("hex") };
}

export async function readProjectDictionary(root: string) {
  const target = path.join(await fs.realpath(root), PROJECT_WORDS_REL);
  const { text, stat } = await readFile(target);
  if (!stat) throw new SourceError(404, `${PROJECT_WORDS_REL} was not found.`);
  return snapshot(text);
}

async function verifyTarget(target: string, expected: Stats | null): Promise<void> {
  const current = await fs.lstat(target).catch((error: unknown) => {
    if (absent(error)) return null;
    throw error;
  });
  if (!current && !expected) return;
  if (current?.isFile() && expected && current.dev === expected.dev && current.ino === expected.ino &&
    current.size === expected.size && current.mtimeMs === expected.mtimeMs && current.ctimeMs === expected.ctimeMs) return;
  throw new SourceError(400, `${PROJECT_WORDS_REL} changed during the dictionary edit. Try again.`);
}

export async function addProjectWords(inputStorage: StorageInput, rawWords: unknown) {
  const { root } = asStorage(inputStorage);
  const { words } = AddProjectWordsInputSchema.parse({ words: rawWords });
  return latexWorkspace(inputStorage).authorWrite("a project dictionary edit", async () => {
    const realRoot = await fs.realpath(root);
    const target = path.join(realRoot, PROJECT_WORDS_REL);
    const { text, stat } = await readFile(target);
    const current = snapshot(text);
    const present = new Set(current.words);
    const added = [...new Set(words)].filter((word) => !present.has(word));
    if (!added.length) return { status: "unchanged" as const, ...current, added };

    const next = `${text}${text && !text.endsWith("\n") ? "\n" : ""}${added.join("\n")}\n`;
    if (Buffer.byteLength(next) > DICTIONARY_MAX_FILE_BYTES) throw sizeError();
    const mode = stat ? stat.mode & 0o777 : 0o644;
    const staged = path.join(realRoot, `.project-words.${randomUUID()}.tmp`);
    const handle = await fs.open(staged, "wx", mode);
    try {
      try {
        await handle.writeFile(next, "utf8");
        await handle.chmod(mode);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await verifyTarget(target, stat);
      await fs.rename(staged, target);
    } finally {
      await fs.rm(staged, { force: true });
    }
    return { status: "written" as const, ...snapshot(next), added };
  });
}
