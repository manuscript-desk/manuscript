import fs from "node:fs";
import path from "node:path";

let cachedRoot: string | null = null;

function isManuscriptRoot(dir: string): boolean {
  const pkgPath = path.join(/* turbopackIgnore: true */ dir, "package.json");
  try {
    const raw = fs.readFileSync(/* turbopackIgnore: true */ pkgPath, "utf8");
    const parsed = JSON.parse(raw) as { name?: unknown };
    return parsed.name === "manuscript";
  } catch {
    return false;
  }
}

function findUp(start: string): string | null {
  let current = path.resolve(/* turbopackIgnore: true */ start);
  for (;;) {
    if (isManuscriptRoot(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/** Canonical installation directory of the Manuscript app, independent of the active thesis workspace. */
export function appRoot(): string {
  if (cachedRoot) return cachedRoot;
  const candidates: string[] = [];
  if (typeof import.meta.dirname === "string" && import.meta.dirname) {
    candidates.push(import.meta.dirname);
  }
  const cwd = process.cwd();
  candidates.push(cwd, path.join(/* turbopackIgnore: true */ cwd, "manuscript"));
  for (const candidate of candidates) {
    const found = findUp(candidate);
    if (found) {
      cachedRoot = fs.realpathSync.native(/* turbopackIgnore: true */ found);
      return cachedRoot;
    }
  }
  throw new Error('Could not locate the Manuscript application root (package.json with name "manuscript").');
}

export function bundledSkillsDir(): string {
  return path.join(/* turbopackIgnore: true */ appRoot(), "skills");
}

export function bundledLintDefaultsDir(): string {
  return path.join(/* turbopackIgnore: true */ appRoot(), "defaults", "lint");
}
