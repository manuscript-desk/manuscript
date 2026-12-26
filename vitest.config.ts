import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "mac/**/*.test.ts", "scripts/**/*.test.ts"],
    setupFiles: ["src/test/git-env.ts", "src/test/research-browser-env.ts"],
    env: { MANUSCRIPT_BACKUP_DIR: "off" },
  },
});
