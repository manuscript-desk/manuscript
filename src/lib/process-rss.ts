import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

export async function readProcessRssBytes(pid: number, options: { signal?: AbortSignal; env?: NodeJS.ProcessEnv } = {}): Promise<number | null> {
  const { stdout } = await exec("/bin/ps", ["-o", "rss=", "-p", String(pid)], { timeout: 1000, ...options })
    .catch((error: { code?: number; stdout?: string }) => {
      if (error.code === 1 && !error.stdout?.trim()) return { stdout: "" };
      throw error;
    });
  if (!stdout.trim()) return null;
  const bytes = Number(stdout.trim()) * 1024;
  if (!Number.isFinite(bytes) || bytes <= 0) throw new Error("Invalid resident memory sample.");
  return bytes;
}
