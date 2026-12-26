import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { appRoot, bundledLintDefaultsDir, bundledSkillsDir } from "./app-root";

it("locates the Manuscript package root independently of the workspace", () => {
  const root = appRoot();
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { name: string };
  expect(pkg.name).toBe("manuscript");
  expect(fs.existsSync(path.join(root, "scripts", "pdf-jail.py"))).toBe(true);
  expect(bundledSkillsDir()).toBe(path.join(root, "skills"));
  expect(bundledLintDefaultsDir()).toBe(path.join(root, "defaults", "lint"));
});
