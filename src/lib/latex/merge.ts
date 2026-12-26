import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { envWithWritableTmpDir, writableTmpDir } from "../tmp-dir";

export type TextMerge = { clean: true; text: string } | { clean: false };

// git merge-file calls edits to neighbouring lines one conflict, and the thesis keeps one sentence per line,
// so a marker line after every line keeps edits to neighbouring sentences apart.
function spread(text: string, mark: string): string {
  return text.split("\n").map((line) => `${line}\n${mark}`).join("\n");
}

function gather(text: string, mark: string): string {
  return text.split("\n").filter((line) => line !== mark).join("\n");
}

export async function mergeText(
  base: string, ours: string, theirs: string, mode: "refuse" | "mine", tmp?: string,
): Promise<TextMerge> {
  const mark = `%manuscript-merge-${randomUUID()}`;
  const baseTmp = tmp ?? (await writableTmpDir());
  await fs.mkdir(baseTmp, { recursive: true });
  const dir = await fs.mkdtemp(path.join(baseTmp, "merge-"));
  const env = await envWithWritableTmpDir();
  try {
    const files = ["ours", "base", "theirs"].map((name) => path.join(/* turbopackIgnore: true */ dir, name));
    await Promise.all(files.map((file, index) => fs.writeFile(file, spread([ours, base, theirs][index], mark))));
    return await new Promise((resolve, reject) => {
      execFile("git", ["merge-file", "-p", ...(mode === "mine" ? ["--ours"] : []), ...files],
        { env, maxBuffer: 16 * 1024 * 1024, timeout: 10_000 }, (error, stdout) => {
          if (!error) resolve({ clean: true, text: gather(stdout, mark) });
          else if (typeof error.code === "number" && error.code > 0 && error.code < 128) resolve({ clean: false });
          else reject(error);
        });
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
