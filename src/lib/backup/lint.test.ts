import path from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });

const root = path.resolve(__dirname, "../../..");
const eslint = new ESLint({ cwd: root });

async function messages(code: string, file: string) {
  const [result] = await eslint.lintText(code, { filePath: path.join(root, file) });
  return result.messages.map((message) => message.ruleId);
}

describe("the backup import rule", () => {
  const relativeCases = [
    ['import { runBackupPass } from "../backup/folder";', "no-restricted-imports"],
    ['export const load = () => import("../backup/folder");', "no-restricted-syntax"],
    ['export const load = () => require("../backup/folder");', "no-restricted-syntax"],
  ] as const;

  it.each(relativeCases)("refuses relative %s across src/lib", async (code, rule) => {
    for (const file of ["src/lib/mcp/probe.ts", "src/lib/history/probe.ts"]) {
      expect(await messages(code, file), file).toContain(rule);
    }
  });

  it.each([
    ['import { runBackupPass } from "@/lib/backup/folder";', "no-restricted-imports"],
    ['export const load = () => import("@/lib/backup/folder");', "no-restricted-syntax"],
    ['export const load = () => require("@/lib/backup/folder");', "no-restricted-syntax"],
  ] as const)("refuses alias internal %s everywhere outside src/lib/backup", async (code, rule) => {
    for (const file of ["src/lib/mcp/probe.ts", "src/lib/history/probe.ts", "src/components/probe.tsx"]) {
      expect(await messages(code, file), file).toContain(rule);
    }
  });

  it("allows relative backup UI imports in src/components and public backup entry points", async () => {
    expect(await messages('import { BackupEntry } from "./backup/backup-entry";\nexport const x = BackupEntry;', "src/components/probe.tsx"))
      .not.toContain("no-restricted-imports");
    for (const code of [
      'import { backup } from "@/lib/backup";\nexport const x = backup;',
      'import type { BackupStatus } from "@/lib/backup/types";\nexport type X = BackupStatus;',
    ]) {
      for (const file of ["src/lib/mcp/probe.ts", "src/components/probe.tsx"]) {
        expect(await messages(code, file), file).not.toContain("no-restricted-imports");
      }
    }
  });
});
