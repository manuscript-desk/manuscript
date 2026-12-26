import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { appRoot, bundledSkillsDir } from "@/lib/app-root";

export const SKILLS_DIR = ".agents/skills";

export const SKILL_URI_SCHEME = "skill://manuscript/";

export interface SkillResourceRecord {
  uri: string;
  name: string;
  mimeType: string;
  size: number;
  digest: `sha256:${string}`;
}

export interface SkillManifest {
  uri: string;
  name: string;
  description: string;
  frontmatter: Record<string, unknown>;
  resources: SkillResourceRecord[];
}

export interface SkillDirectoryEntry {
  name: string;
  uri: string;
  kind: "file" | "directory";
  size?: number;
  digest?: `sha256:${string}`;
}

const SKIP_ENTRIES = new Set([".git", "node_modules", "__pycache__", ".DS_Store", ".pytest_cache"]);

function mimeTypeFor(relPath: string): string {
  const ext = path.posix.extname(relPath).toLowerCase();
  switch (ext) {
    case ".md":
      return "text/markdown";
    case ".json":
      return "application/json";
    case ".py":
      return "text/x-python";
    case ".ts":
    case ".mts":
      return "text/typescript";
    case ".js":
    case ".mjs":
      return "text/javascript";
    case ".sh":
      return "text/x-shellscript";
    case ".yaml":
    case ".yml":
      return "text/yaml";
    case ".tex":
      return "application/x-tex";
    case ".mplstyle":
    case ".txt":
      return "text/plain";
    default:
      return "application/octet-stream";
  }
}

function encodeSkillUri(skillDirName: string, relPath = ""): string {
  const segments = [skillDirName, ...relPath.split("/").filter(Boolean)].map((part) => encodeURIComponent(part));
  return `${SKILL_URI_SCHEME}${segments.join("/")}`;
}

function parseScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function formatSkillDescription(raw: unknown): string {
  if (raw === undefined || raw === "") return "";
  const text = Array.isArray(raw) ? `[${raw.map((item) => String(item)).join(", ")}]` : String(raw);
  return text.replace(/\s+/g, " ").trim();
}

export function parseSkillFrontmatter(markdown: string): Record<string, unknown> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
  if (!match) return {};
  const lines = match[1].split(/\r?\n/);
  const result: Record<string, unknown> = {};
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1];
    const value = kv[2].trim();
    if (/^[>|][+-]?$/.test(value)) {
      const folded: string[] = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === "")) {
        folded.push(lines[++i].trim());
      }
      result[key] = value.startsWith("|") ? folded.join("\n").trim() : folded.filter(Boolean).join(" ");
    } else if (value === "") {
      const items: unknown[] = [];
      while (i + 1 < lines.length && /^\s+-\s+/.test(lines[i + 1])) {
        items.push(parseScalar(lines[++i].replace(/^\s+-\s+/, "")));
      }
      result[key] = items.length > 0 ? items : "";
    } else if (value.startsWith("[") && value.endsWith("]")) {
      const inner = value.slice(1, -1).trim();
      result[key] = inner ? inner.split(",").map((part) => parseScalar(part)) : [];
    } else {
      result[key] = parseScalar(value);
    }
  }
  return result;
}

function sameNode(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

async function isDescendantByInode(ancestorStat: Stats, targetPath: string): Promise<boolean> {
  let current = targetPath;
  for (;;) {
    let stat: Stats;
    try {
      stat = await fs.stat(current);
    } catch {
      return false;
    }
    if (sameNode(stat, ancestorStat)) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

async function readConfinedFileBytes(filePath: string, expectedStat: Stats): Promise<Buffer | null> {
  if (!expectedStat.isFile() || expectedStat.isSymbolicLink() || expectedStat.nlink !== 1) {
    return null;
  }
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(filePath, flags);
    const openStat = await handle.stat();
    if (!openStat.isFile() || openStat.nlink !== 1 || !sameNode(openStat, expectedStat)) {
      return null;
    }
    return await handle.readFile();
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function resolveConfinedSubdir(
  ancestorRoot: string,
  relSubdir: string,
): Promise<{ realSkillsRoot: string; skillsStat: Stats } | null> {
  let realRoot: string;
  let rootStat: Stats;
  try {
    realRoot = await fs.realpath(ancestorRoot);
    rootStat = await fs.stat(realRoot);
  } catch {
    return null;
  }

  let current = realRoot;
  for (const segment of relSubdir.split("/").filter(Boolean)) {
    current = path.join(current, segment);
    let stat: Stats;
    try {
      stat = await fs.lstat(current);
    } catch {
      return null;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
  }

  let realSkillsRoot: string;
  let skillsStat: Stats;
  try {
    realSkillsRoot = await fs.realpath(current);
    skillsStat = await fs.stat(realSkillsRoot);
  } catch {
    return null;
  }
  if (!(await isDescendantByInode(rootStat, realSkillsRoot))) return null;
  return { realSkillsRoot, skillsStat };
}

async function resolveConfinedSkillsRoot(root: string): Promise<{ realSkillsRoot: string; skillsStat: Stats } | null> {
  return resolveConfinedSubdir(root, SKILLS_DIR);
}

async function resolveConfinedBundledSkillsRoot(): Promise<{ realSkillsRoot: string; skillsStat: Stats } | null> {
  const root = appRoot();
  const rel = path.relative(root, bundledSkillsDir()).split(path.sep).join("/");
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return resolveConfinedSubdir(root, rel);
}

async function resolveSkillDirInRoot(
  skillsRoot: { realSkillsRoot: string; skillsStat: Stats },
  skillDirName: string,
): Promise<{ realSkillDir: string; skillStat: Stats } | null> {
  const candidate = path.join(skillsRoot.realSkillsRoot, skillDirName);
  try {
    const dirStat = await fs.lstat(candidate);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
    const realSkillDir = await fs.realpath(candidate);
    const skillStat = await fs.stat(realSkillDir);
    if (!(await isDescendantByInode(skillsRoot.skillsStat, realSkillDir))) return null;
    return { realSkillDir, skillStat };
  } catch {
    return null;
  }
}

async function resolveConfinedSkillDir(
  root: string,
  skillDirName: string,
): Promise<{ realSkillDir: string; skillStat: Stats } | null> {
  if (
    !skillDirName ||
    skillDirName.startsWith(".") ||
    skillDirName.includes("/") ||
    skillDirName.includes("\\") ||
    skillDirName.includes("\0")
  ) {
    return null;
  }
  const workspaceRoot = await resolveConfinedSkillsRoot(root);
  if (workspaceRoot) {
    const hit = await resolveSkillDirInRoot(workspaceRoot, skillDirName);
    if (hit) return hit;
  }
  const bundledRoot = await resolveConfinedBundledSkillsRoot();
  if (bundledRoot) {
    return resolveSkillDirInRoot(bundledRoot, skillDirName);
  }
  return null;
}

async function resolveConfinedPath(
  baseDir: string,
  baseStat: Stats,
  relPath: string,
  expected: "file" | "directory",
): Promise<{ realTarget: string; stat: Stats } | null> {
  const segments = relPath ? relPath.split("/") : [];
  if (segments.length === 0 && expected !== "directory") return null;

  let current = baseDir;
  let leafStat: Stats = baseStat;
  for (let i = 0; i < segments.length; i += 1) {
    current = path.join(current, segments[i]);
    let stat: Stats;
    try {
      stat = await fs.lstat(current);
    } catch {
      return null;
    }
    if (stat.isSymbolicLink()) return null;
    const isLast = i === segments.length - 1;
    if (isLast) {
      if (expected === "file" ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()) return null;
      leafStat = stat;
    } else if (!stat.isDirectory()) {
      return null;
    }
  }

  let realTarget: string;
  try {
    realTarget = await fs.realpath(current);
  } catch {
    return null;
  }
  if (!(await isDescendantByInode(baseStat, realTarget))) return null;
  return { realTarget, stat: leafStat };
}

async function walkSkillFiles(skillDir: string, skillName: string, relDir = ""): Promise<SkillResourceRecord[]> {
  const currentDir = relDir ? path.join(skillDir, relDir) : skillDir;
  const entries = await fs.readdir(currentDir, { withFileTypes: true });
  const records: SkillResourceRecord[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (SKIP_ENTRIES.has(entry.name) || entry.name.endsWith(".pyc")) continue;
    const full = path.join(currentDir, entry.name);
    const stat = await fs.lstat(full);
    if (stat.isSymbolicLink()) continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (stat.isDirectory()) {
      records.push(...(await walkSkillFiles(skillDir, skillName, rel)));
    } else if (stat.isFile()) {
      const bytes = await readConfinedFileBytes(full, stat);
      if (!bytes) continue;
      const hash = createHash("sha256").update(bytes).digest("hex");
      records.push({
        uri: encodeSkillUri(skillName, rel),
        name: rel,
        mimeType: mimeTypeFor(rel),
        size: bytes.byteLength,
        digest: `sha256:${hash}`,
      });
    }
  }
  return records;
}

async function loadSkillsFromRoot(
  skillsRoot: { realSkillsRoot: string; skillsStat: Stats },
  into: Map<string, SkillManifest>,
): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(skillsRoot.realSkillsRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isSymbolicLink() || !entry.isDirectory() || entry.name.startsWith(".")) continue;
    const confinedDir = await resolveSkillDirInRoot(skillsRoot, entry.name);
    if (!confinedDir) continue;
    const skillMd = await resolveConfinedPath(confinedDir.realSkillDir, confinedDir.skillStat, "SKILL.md", "file");
    if (!skillMd) continue;
    const bytes = await readConfinedFileBytes(skillMd.realTarget, skillMd.stat);
    if (!bytes) continue;
    const text = bytes.toString("utf8");
    const frontmatter = parseSkillFrontmatter(text);
    const name = typeof frontmatter.name === "string" && frontmatter.name.trim() ? frontmatter.name.trim() : entry.name;
    const description = formatSkillDescription(frontmatter.description);
    const resources = await walkSkillFiles(confinedDir.realSkillDir, entry.name);
    into.set(entry.name, {
      uri: encodeSkillUri(entry.name, "SKILL.md"),
      name,
      description,
      frontmatter,
      resources,
    });
  }
}

export async function listSkills(root: string): Promise<SkillManifest[]> {
  const byDir = new Map<string, SkillManifest>();
  const bundledRoot = await resolveConfinedBundledSkillsRoot();
  if (bundledRoot) await loadSkillsFromRoot(bundledRoot, byDir);
  const workspaceRoot = await resolveConfinedSkillsRoot(root);
  if (workspaceRoot) await loadSkillsFromRoot(workspaceRoot, byDir);
  return [...byDir.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, manifest]) => manifest);
}

function parseSkillUri(uri: string): { skillDirName: string; relPath: string } | null {
  if (!uri.startsWith(SKILL_URI_SCHEME)) return null;
  const rest = uri.slice(SKILL_URI_SCHEME.length).replace(/\/+$/, "");
  const rawParts = rest.split("/");
  if (rawParts.length === 0 || !rawParts[0]) return null;
  const parts: string[] = [];
  for (const raw of rawParts) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (
      !decoded ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      decoded.includes("\0")
    ) {
      return null;
    }
    parts.push(decoded);
  }
  return { skillDirName: parts[0], relPath: parts.slice(1).join("/") };
}

export async function getSkill(root: string, uriOrName: string): Promise<SkillManifest | null> {
  const skills = await listSkills(root);
  if (uriOrName.startsWith(SKILL_URI_SCHEME)) {
    const parsed = parseSkillUri(uriOrName);
    if (!parsed) return null;
    const canonical = encodeSkillUri(parsed.skillDirName, "SKILL.md");
    return skills.find((s) => s.uri === uriOrName || s.uri === canonical) ?? null;
  }
  const canonical = encodeSkillUri(uriOrName, "SKILL.md");
  return skills.find((s) => s.name === uriOrName || s.uri === canonical) ?? null;
}

export async function readSkillResource(
  root: string,
  uri: string,
): Promise<{ uri: string; mimeType: string; text: string; digest: `sha256:${string}`; size: number } | null> {
  const parsed = parseSkillUri(uri);
  if (!parsed || !parsed.relPath) return null;
  const confinedDir = await resolveConfinedSkillDir(root, parsed.skillDirName);
  if (!confinedDir) return null;
  const target = await resolveConfinedPath(confinedDir.realSkillDir, confinedDir.skillStat, parsed.relPath, "file");
  if (!target) return null;

  const bytes = await readConfinedFileBytes(target.realTarget, target.stat);
  if (!bytes) return null;
  const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}` as const;
  return {
    uri,
    mimeType: mimeTypeFor(parsed.relPath),
    text: bytes.toString("utf8"),
    digest,
    size: bytes.byteLength,
  };
}

export async function readSkillDirectory(root: string, uri: string): Promise<SkillDirectoryEntry[] | null> {
  const parsed = parseSkillUri(uri);
  if (!parsed) return null;
  const confinedDir = await resolveConfinedSkillDir(root, parsed.skillDirName);
  if (!confinedDir) return null;
  const target = await resolveConfinedPath(confinedDir.realSkillDir, confinedDir.skillStat, parsed.relPath, "directory");
  if (!target) return null;

  const entries = await fs.readdir(target.realTarget, { withFileTypes: true });
  const results: SkillDirectoryEntry[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (SKIP_ENTRIES.has(entry.name) || entry.name.endsWith(".pyc")) continue;
    const childPath = path.join(target.realTarget, entry.name);
    const childStat = await fs.lstat(childPath);
    if (childStat.isSymbolicLink()) continue;
    const childRel = parsed.relPath ? `${parsed.relPath}/${entry.name}` : entry.name;
    const childUri = encodeSkillUri(parsed.skillDirName, childRel);
    if (childStat.isDirectory()) {
      results.push({ name: entry.name, uri: childUri, kind: "directory" });
    } else if (childStat.isFile()) {
      const bytes = await readConfinedFileBytes(childPath, childStat);
      if (!bytes) continue;
      results.push({
        name: entry.name,
        uri: childUri,
        kind: "file",
        size: bytes.byteLength,
        digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
      });
    }
  }
  return results;
}
