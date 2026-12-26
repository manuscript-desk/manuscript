import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { appRoot } from "@/lib/app-root";
import { acquireLock, releaseLock } from "@/lib/lock";
import { lintTools, lintToolsMissing, requireLintTools } from "@/lib/figures/test-tools";
import { editThesisSource } from "@/lib/mcp/thesis-ops";
import { AddProjectWordsInputSchema, addProjectWords, DICTIONARY_MAX_FILE_BYTES, PROJECT_WORDS_REL, ProjectWordSchema, readProjectDictionary } from "./dictionary";
import { latexWorkspace } from "./workspace";

const exampleThesis = path.join(appRoot(), "examples/minimal-thesis");
const withTools = it.skipIf(!lintTools && !requireLintTools);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
let root: string;
let target: string;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-dictionary-")));
  target = path.join(root, PROJECT_WORDS_REL);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

it.each([1, 50, 51])("enforces the batch limit for %i words", async (count) => {
  const words = Array.from({ length: count }, (_, i) => `Word-${i}`);
  if (count === 51) {
    await expect(addProjectWords(root, words)).rejects.toBeInstanceOf(z.ZodError);
    await expect(fs.readdir(root)).resolves.toEqual([]);
  } else {
    await expect(addProjectWords(root, words)).resolves.toMatchObject({ status: "written", words, count, added: words });
    await expect(fs.readFile(target, "utf8")).resolves.toBe(`${words.join("\n")}\n`);
  }
});

it("publishes an MCP input schema and rejects empty batches and extra properties", () => {
  expect(z.toJSONSchema(AddProjectWordsInputSchema)).toMatchObject({
    type: "object", additionalProperties: false, required: ["words"],
    properties: { words: { minItems: 1, maxItems: 50, items: { minLength: 2, maxLength: 64 } } },
  });
  expect(AddProjectWordsInputSchema.safeParse({ words: [] }).success).toBe(false);
  expect(AddProjectWordsInputSchema.safeParse({ words: ["EEG"], path: "other.txt" }).success).toBe(false);
});

it.each(["EEG-2", "a1", "a".repeat(64)])("accepts a dictionary word of length %s", (word) => {
  expect(ProjectWordSchema.parse(word)).toBe(word);
});

it.each([
  "a", "a".repeat(65), "123", "11-22", "café", "a_b", "a--b", "-word", "word-", "/word",
  " word", "word ", "two words", "word\t", "word\n", "word\r", "word\r\n", "word\u2028", "wo\0rd", "wor\u001bd",
  "cspell:disable", "spell-checker:ignore", "LocalWords:word", "#word", "!word", "~word", "+word", "*word", ":word",
])("rejects %j without changing the file when the rest of the batch is valid", async (word) => {
  await fs.writeFile(target, "Original\n");
  await expect(addProjectWords(root, ["Valid", word])).rejects.toBeInstanceOf(z.ZodError);
  await expect(fs.readdir(root)).resolves.toEqual([PROJECT_WORDS_REL]);
  await expect(fs.readFile(target, "utf8")).resolves.toBe("Original\n");
});

it("creates a missing file, preserves existing lines and mode, and deduplicates exact-case words in input order", async () => {
  await expect(readProjectDictionary(root)).rejects.toMatchObject({ status: 404 });
  await expect(addProjectWords(root, ["First"])).resolves.toMatchObject({ status: "written" });
  expect((await fs.stat(target)).mode & 0o777).toBe(0o644);
  const before = "\uFEFF# A comment\r\n\r\nFirst  \r\nSecond";
  await fs.writeFile(target, before);
  await fs.chmod(target, 0o640);
  await expect(readProjectDictionary(root)).resolves.toEqual({ path: PROJECT_WORDS_REL, words: ["First", "Second"], count: 2, version: hash(before) });
  const after = `${before}\nfirst\nThird\n`;
  const expected = { path: PROJECT_WORDS_REL, words: ["First", "Second", "first", "Third"], count: 4, version: hash(after) };
  await expect(addProjectWords(root, ["First", "first", "Third", "first"])).resolves.toEqual({ ...expected, status: "written", added: ["first", "Third"] });
  await expect(readProjectDictionary(root)).resolves.toEqual(expected);
  await expect(fs.readFile(target, "utf8")).resolves.toBe(after);
  expect((await fs.stat(target)).mode & 0o777).toBe(0o640);
  expect((await fs.readdir(root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

it("refuses symlinks and directories without modifying them", async () => {
  const other = path.join(root, "other.txt");
  await fs.writeFile(other, "Original\n");
  await fs.symlink(other, target);
  for (const operation of [readProjectDictionary, (dir: string) => addProjectWords(dir, ["Another"])]) {
    await expect(operation(root)).rejects.toMatchObject({ status: 403, message: expect.stringContaining("symbolic link") });
  }
  await fs.unlink(target);
  await fs.mkdir(target);
  for (const operation of [readProjectDictionary, (dir: string) => addProjectWords(dir, ["Another"])]) {
    await expect(operation(root)).rejects.toMatchObject({ status: 403, message: expect.stringContaining("regular file") });
  }
  await expect(fs.readFile(other, "utf8")).resolves.toBe("Original\n");
  await expect(fs.readdir(target)).resolves.toEqual([]);
});

it("refuses malformed UTF-8 and oversized files, and prevents writes that would exceed the cap", async () => {
  await fs.writeFile(target, Buffer.from([0xc3, 0x28]));
  await expect(readProjectDictionary(root)).rejects.toThrow("valid UTF-8");
  await expect(addProjectWords(root, ["Another"])).rejects.toThrow("valid UTF-8");
  const limit = DICTIONARY_MAX_FILE_BYTES;
  expect(limit).toBe(512 * 1024);
  await fs.writeFile(target, Buffer.alloc(limit + 1, 0x0a));
  await expect(readProjectDictionary(root)).rejects.toThrow("524288 bytes");
  await expect(addProjectWords(root, ["Another"])).rejects.toThrow("524288 bytes");
  await fs.truncate(target, limit);
  await expect(readProjectDictionary(root)).resolves.toMatchObject({ count: 0 });
  await expect(addProjectWords(root, ["Another"])).rejects.toThrow("524288 bytes");
  expect((await fs.stat(target)).size).toBe(limit);
});

it("respects an existing LaTeX run lock", async () => {
  await latexWorkspace(root).started();
  await fs.writeFile(target, "Original\n");
  await acquireLock(root, { runId: "run-dictionary-held", sectionId: "sec:one" });
  try {
    await expect(addProjectWords(root, ["Another"])).resolves.toEqual({ status: "held", sectionId: "sec:one" });
    await expect(fs.readFile(target, "utf8")).resolves.toBe("Original\n");
  } finally {
    await releaseLock(root, "run-dictionary-held");
  }
});

it("preserves concurrent additions and leaves bytes and mtime untouched on replay", async () => {
  const results = await Promise.all([addProjectWords(root, ["First"]), addProjectWords(root, ["Second"])]);
  expect(results.map((item) => item.status)).toEqual(["written", "written"]);
  const before = await fs.readFile(target);
  expect(before.toString().trimEnd().split("\n").sort()).toEqual(["First", "Second"]);
  const fixedTime = new Date("2025-01-01T00:00:00Z");
  await fs.utimes(target, fixedTime, fixedTime);
  await expect(addProjectWords(root, ["Second", "First", "Second"])).resolves.toMatchObject({ status: "unchanged", added: [], version: hash(before.toString()) });
  await expect(fs.readFile(target)).resolves.toEqual(before);
  expect((await fs.stat(target)).mtimeMs).toBe(fixedTime.valueOf());
});

it("refuses to replace a file that appeared before publication and removes the stage", async () => {
  const lstat = fs.lstat.bind(fs);
  const recheck = vi.spyOn(fs, "lstat").mockImplementation((async (file, options) => {
    if (file === target) await fs.writeFile(target, "OtherWriter\n", { flag: "wx" });
    return lstat(file, options);
  }) as typeof fs.lstat);
  await expect(addProjectWords(root, ["OurWord"])).rejects.toThrow("changed during the dictionary edit");
  recheck.mockRestore();
  await expect(fs.readFile(target, "utf8")).resolves.toBe("OtherWriter\n");
  expect((await fs.readdir(root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

withTools("lets real cspell accept a previously unknown word in a thesis edit", async () => {
  expect(lintTools, lintToolsMissing).toBe(true);
  execFileSync("git", ["init", "-q"], { cwd: root });
  for (const name of [".latexindent.yaml", ".chktexrc", "cspell.config.yaml", PROJECT_WORDS_REL]) {
    await fs.copyFile(path.join(exampleThesis, name), path.join(root, name));
  }
  await fs.mkdir(path.join(root, "thesis", "prose"), { recursive: true });
  const file = "thesis/prose/one.tex";
  const word = "Zorflimnark";
  const input = { path: file, oldText: "A valid word.", newText: `A valid ${word}.` };
  await fs.writeFile(path.join(root, file), `${input.oldText}\n`);
  vi.spyOn(latexWorkspace(root), "build").mockReturnValue({ running: null, queued: false, last: null, shown: null });

  await expect(editThesisSource(root, input)).resolves.toMatchObject({ ok: false, changed: false, message: expect.stringContaining(`cspell does not know ${word}.`) });
  await expect(fs.readFile(path.join(root, file), "utf8")).resolves.toBe(`${input.oldText}\n`);
  await expect(addProjectWords(root, [word])).resolves.toMatchObject({ status: "written", added: [word] });
  await expect(editThesisSource(root, input)).resolves.toMatchObject({ ok: true, changed: true });
  await expect(fs.readFile(path.join(root, file), "utf8")).resolves.toBe(`${input.newText}\n`);
}, 90_000);
