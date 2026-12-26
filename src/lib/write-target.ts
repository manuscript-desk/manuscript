import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { inScope } from "./history";
import { isStoragePath } from "./workspace/names.ts";

export const WRITE_DIRS = ["thesis", "notes", "references", "sources/papers", "figures", "findings"];
const SCRATCH_DIRS = [".cache"];
const PDF_THUMB_CACHE = ".cache/pdfthumb";
const PDF_DIR = "sources/papers";
const WRITE_LOCATIONS = `${WRITE_DIRS.filter((dir) => dir !== PDF_DIR).join(", ")}, plus scratch files under ${SCRATCH_DIRS.map((dir) => `${dir}/`).join(", ")}`;
export const BUILD_CONFIG = /^(?:\.?latexmkrc|makefile|gnumakefile|.*\.mk)$/i;
export const TOOL_CONFIG =
  /^(?:\.markdownlint.*|\.?cspell.*|package(?:-lock)?\.json|\.npmrc|\.yarnrc.*|\.?latexindent.*|localsettings\.ya?ml|\.indentconfig\.ya?ml|\.?chktexrc|\.?biber.*\.conf|pyproject\.toml|uv\.toml|\.python-version|texmf\.cnf|\.pre-commit-config\.ya?ml|\.gitignore|claude(?:\.local)?\.md|agents\.md)$/i;
export const CONFIG_DIRS = /^(?:\.claude|\.agents|\.cursor|\.vscode|\.github|node_modules)$/i;
const WRITE_EXTENSIONS = new Set([
  ".tex", ".bib", ".md", ".txt", ".csv", ".tsv", ".json", ".yaml", ".yml", ".dat", ".ipynb",
  ".png", ".jpg", ".jpeg", ".gif", ".svg", ".pdf", ".eps", ".tikz", ".pgf",
]);
const SECRET = /^(?:\.env(?:\..*)?|.*\.pem|.*\.key|id_(?:rsa|dsa|ecdsa|ed25519)|\.netrc|\.npmrc|credentials(?:\..*)?)$/i;
export const GIT_METADATA = /^(?:\.git|\.gitmodules|\.gitattributes)$/i;

// APFS opens a name after NFD and full Unicode case folding.
export function foldName(name: string): string {
  let folded = name.normalize("NFD");
  for (let round = 0; round < 4; round++) {
    const next = folded.toUpperCase().toLowerCase().normalize("NFD");
    if (next === folded) break;
    folded = next;
  }
  return folded;
}

export function secretPath(value: string): boolean {
  return SECRET.test(foldName(path.basename(value)));
}

const foldedEqual = (a: string, b: string) => foldName(a) === foldName(b);

interface Place { real: string; tail: string[] }

function walk(start: string, parts: string[]): Place | null {
  let real: string;
  try { real = fs.realpathSync.native(start); } catch { return null; }
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (part === "" || part === ".") continue;
    const next = part === ".." ? path.dirname(real) : path.join(real, part);
    try {
      real = fs.realpathSync.native(next);
      continue;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
    }
    try { if (fs.lstatSync(next, { throwIfNoEntry: false })) return null; } catch { return null; }
    const tail = parts.slice(index).filter((name) => name !== "" && name !== ".");
    return tail.includes("..") ? null : { real, tail };
  }
  return { real, tail: [] };
}

function locate(root: string, raw: string): Place | null {
  const parts = raw.split("/");
  const physical = walk(path.isAbsolute(raw) ? "/" : root, parts);
  if (!parts.includes("..")) return physical;
  const textual = walk("/", path.resolve(root, raw).split("/"));
  return physical && textual && physical.real === textual.real && physical.tail.join("/") === textual.tail.join("/") ? physical : null;
}

function fileId(file: string): string | null {
  try {
    const stat = fs.statSync(file, { bigint: true });
    return `${stat.dev}:${stat.ino}`;
  } catch {
    return null;
  }
}

function sameFile(a: string, b: string): boolean {
  const id = fileId(a);
  return id !== null && id === fileId(b);
}

function within(outer: Place | null, inner: Place): boolean {
  if (outer === null) return false;
  if (outer.tail.length === 0) {
    const id = fileId(outer.real);
    if (id === null) return false;
    for (let dir = inner.real; ; dir = path.dirname(dir)) {
      if (fileId(dir) === id) return true;
      if (path.dirname(dir) === dir) return false;
    }
  }
  return sameFile(inner.real, outer.real) && inner.tail.length >= outer.tail.length && outer.tail.every((name, index) => foldedEqual(name, inner.tail[index]));
}

function inside(root: string, target: Place, protectedRel: string): boolean {
  return within(locate(root, protectedRel), target);
}

function resolveInRepo(root: string, raw: unknown): { rel: string; place: Place } | { error: string } {
  if (typeof raw !== "string" || raw === "") return { error: "A file path is required." };
  if (raw.startsWith("~")) return { error: `${raw} starts with ~, which a tool may read as a home folder.` };
  let rootReal: string;
  try { rootReal = fs.realpathSync.native(root); } catch { return { error: "The repository folder cannot be read." }; }
  const place = locate(root, raw);
  if (place === null) return { error: `${raw} does not resolve to one place inside the repository.` };
  const relative = path.relative(rootReal, place.real);
  if (isStoragePath(foldName(raw)) || isStoragePath(foldName(path.join(relative, ...place.tail)))) {
    return { error: "This path is reserved for Manuscript storage." };
  }
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return { error: `${raw} is outside the repository.` };
  return { rel: [...(relative ? relative.split(path.sep) : []), ...place.tail].join("/"), place };
}

function hasOtherNames(place: Place): boolean {
  if (place.tail.length) return false;
  try {
    const stat = fs.statSync(place.real);
    return !stat.isDirectory() && stat.nlink > 1;
  } catch {
    return false;
  }
}

function gitIgnores(root: string, rel: string): boolean {
  if (!fs.lstatSync(path.join(root, ".git"), { throwIfNoEntry: false })) return false;
  try {
    execFileSync("git", ["check-ignore", "-q", "--", rel], { cwd: root, stdio: "ignore" });
    return true;
  } catch (error) {
    // Exit 1 means not ignored; anything else means Git could not answer, so fail closed.
    return (error as { status?: number }).status !== 1;
  }
}

export function writeTarget(root: string, raw: unknown): { rel: string } | { error: string } {
  const resolved = resolveInRepo(root, raw);
  if ("error" in resolved) return { error: `${resolved.error} Write only inside ${WRITE_LOCATIONS}.` };
  const { rel } = resolved;
  if (inside(root, resolved.place, PDF_THUMB_CACHE)) return { error: "The PDF preview helper cache is reserved." };
  const segments = rel.split("/").map(foldName);
  const name = segments[segments.length - 1];
  if (segments[0] === "manuscript" || segments.some((segment) => GIT_METADATA.test(segment) || CONFIG_DIRS.test(segment))) {
    return { error: `${rel} is off limits. Write only inside ${WRITE_LOCATIONS}.` };
  }
  if (BUILD_CONFIG.test(name) || TOOL_CONFIG.test(name)) {
    return { error: `${rel} is configuration that make, the linters or the agent load. Do not write it.` };
  }
  if (hasOtherNames(resolved.place)) return { error: `${rel} has more than one name on disk, so writing it would change another file too.` };
  const scratch = SCRATCH_DIRS.some((dir) => rel.startsWith(`${dir}/`));
  const allowed = scratch || WRITE_DIRS.some((dir) => rel.startsWith(`${dir}/`));
  if (!allowed) return { error: `${rel} is not in a writable folder. Write only inside ${WRITE_LOCATIONS}.` };
  if (!WRITE_EXTENSIONS.has(path.extname(name).toLowerCase())) {
    return { error: `${rel} is not a thesis file type. Write only ${[...WRITE_EXTENSIONS].join(", ")} files.` };
  }
  if (!scratch && !rel.startsWith(PDF_DIR + "/") && !inScope(rel)) return { error: `${rel} is outside the thesis files.` };
  if (!scratch && gitIgnores(root, rel)) {
    return { error: `${rel} is ignored by Git. Choose a different file name.` };
  }
  return { rel };
}
