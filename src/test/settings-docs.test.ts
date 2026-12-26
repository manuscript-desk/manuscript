import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const app = path.resolve(import.meta.dirname, "../..");

function extractSettingsSection(readme: string): string | null {
  const heading = "\n## Settings\n";
  const headingStart = readme.indexOf(heading);
  if (headingStart !== -1) {
    const nextHeading = readme.indexOf("\n## ", headingStart + heading.length);
    return nextHeading === -1 ? readme.slice(headingStart) : readme.slice(headingStart, nextHeading);
  }
  const summary = "<summary>Environment variables</summary>";
  const summaryStart = readme.indexOf(summary);
  if (summaryStart !== -1) {
    const detailsEnd = readme.indexOf("</details>", summaryStart + summary.length);
    return detailsEnd === -1 ? null : readme.slice(summaryStart, detailsEnd);
  }
  return null;
}

it("documents in the README every MANUSCRIPT_ setting that the app's code reads", () => {
  const readme = fs.readFileSync(path.join(app, "README.md"), "utf8");
  const settings = extractSettingsSection(readme);
  const used = new Set<string>();
  const src = path.join(app, "src");
  for (const entry of fs.readdirSync(src, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(ts|tsx|mjs)$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
    if (path.relative(src, entry.parentPath).split(path.sep)[0] === "test") continue;
    for (const [name] of fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8").matchAll(/\bMANUSCRIPT_[A-Z][A-Z_]*\b/g)) used.add(name);
  }
  expect(settings, "README must contain a '## Settings' or '<summary>Environment variables</summary>' section").not.toBeNull();
  expect(used).toContain("MANUSCRIPT_RESEARCH_CHROME");
  for (const name of used) expect(settings, name).toContain(`\`${name}`);
});
