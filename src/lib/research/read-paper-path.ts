import fs from "node:fs";
import path from "node:path";
import { bundledSkillsDir } from "@/lib/app-root";

export const READ_PAPER_WORKSPACE_DIR = ".agents/skills/read-paper";

/** Absolute path to a file inside the bundled read-paper skill. */
export function bundledReadPaperFile(relPath: string): string {
  return path.join(bundledSkillsDir(), "read-paper", relPath);
}

/**
 * Resolves a file inside the read-paper skill, preferring a workspace override
 * under `<workspaceRoot>/.agents/skills/read-paper/` and falling back to the
 * skill bundled with Manuscript.
 */
export function resolveReadPaperFile(workspaceRoot: string, relPath: string): string {
  const override = path.join(workspaceRoot, READ_PAPER_WORKSPACE_DIR, relPath);
  if (fs.existsSync(override)) return override;
  return bundledReadPaperFile(relPath);
}
