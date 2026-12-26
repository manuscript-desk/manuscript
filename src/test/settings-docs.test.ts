import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const app = path.resolve(import.meta.dirname, "../..");

it("documents in the README every MANUSCRIPT_ setting that the app's code reads", () => {
  const readme = fs.readFileSync(path.join(app, "README.md"), "utf8");
  const start = readme.indexOf("\n## Settings\n");
  const settings = readme.slice(start, readme.indexOf("\n## ", start + 1));
  const used = new Set<string>();
  const src = path.join(app, "src");
  for (const entry of fs.readdirSync(src, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(ts|tsx|mjs)$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
    if (path.relative(src, entry.parentPath).split(path.sep)[0] === "test") continue;
    for (const [name] of fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8").matchAll(/\bMANUSCRIPT_[A-Z][A-Z_]*\b/g)) used.add(name);
  }
  expect(start).toBeGreaterThan(0);
  expect(used).toContain("MANUSCRIPT_RESEARCH_CHROME");
  for (const name of used) expect(settings, name).toContain(`\`${name}`);
});
