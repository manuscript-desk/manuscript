import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

export async function openOutputFile(out: string, relative: string) {
  const parts = relative.split(path.sep);
  if (parts.some((part) => !part || part === "." || part === "..")) throw new Error("Invalid LaTeX output path.");
  let dir = out;
  for (const part of ["", ...parts.slice(0, -1)]) {
    dir = path.join(dir, part);
    if (!(await fs.lstat(dir)).isDirectory()) throw new Error("The LaTeX output path is not a directory.");
  }
  const handle = await fs.open(path.join(dir, parts.at(-1)!), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("A LaTeX output is not a regular single-link file.");
    return { handle, stat };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function readOutputFile(out: string, relative: string): Promise<Buffer> {
  const { handle } = await openOutputFile(out, relative);
  try { return await handle.readFile(); } finally { await handle.close(); }
}
